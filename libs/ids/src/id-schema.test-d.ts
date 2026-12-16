import { describe, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { idPrefix } from '#id-prefix.js';
import type { IdPrefix, SharedIdPrefix, UniqueIdPrefix } from '#id-prefix.js';
import { opaqueIdFormat, prefixedIdFormat, sha256DigestFormat } from '#id-formats.js';
import { idSchema } from '#id-schema.js';
import type { Id, IdSchema } from '#id-schema.js';

type ProjectId = Id<'ProjectId'>;
type WorkingCopyId = Id<'WorkingCopyId'>;
type ContentDigest = Id<'ContentDigest', `sha256:${string}`>;
type ActionDigest = Id<'ActionDigest', `sha256:${string}`>;

const projectIdSchema: IdSchema<ProjectId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }),
);
const workingCopyIdSchema: IdSchema<WorkingCopyId> = idSchema(opaqueIdFormat({ noun: 'working copy', maxLength: 64 }));
const contentDigestSchema: IdSchema<ContentDigest> = idSchema(sha256DigestFormat({ noun: 'content digest' }));

const takesProject = (projectId: ProjectId): ProjectId => projectId;
const takesDigest = (digest: ActionDigest): ActionDigest => digest;

describe('Id and IdSchema', () => {
  it('should produce the annotated kind from a parse', () => {
    expectTypeOf(projectIdSchema.parse('x')).toEqualTypeOf<ProjectId>();
    expectTypeOf(contentDigestSchema.parse('x')).toEqualTypeOf<ContentDigest>();
    expectTypeOf<z.output<typeof projectIdSchema>>().toEqualTypeOf<ProjectId>();
    expectTypeOf<z.input<typeof projectIdSchema>>().toEqualTypeOf<string>();
  });

  it('should keep a plain string and every other kind out of a kind', () => {
    // @ts-expect-error -- a plain string is not a project id: parse it at the boundary
    takesProject('proj_aaaaaaaaaaaaaaaaaaaaa');
    // @ts-expect-error -- a working-copy id is not a project id
    takesProject(workingCopyIdSchema.parse('wc'));
    // @ts-expect-error -- a content digest is not an action digest, though both are sha256:
    takesDigest(contentDigestSchema.parse('sha256:0'));
    // @ts-expect-error -- a parsed project id is not assignable to a working-copy slot
    const wrongSlot: WorkingCopyId = projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa');
    expectTypeOf(wrongSlot).toEqualTypeOf<WorkingCopyId>();
    expectTypeOf<ProjectId>().not.toEqualTypeOf<WorkingCopyId>();
  });

  it('should read an id as a string, and its base as the base', () => {
    expectTypeOf(projectIdSchema.parse('x')).toExtend<string>();
    expectTypeOf(contentDigestSchema.parse('x')).toExtend<`sha256:${string}`>();
    expectTypeOf(projectIdSchema.parse('x').length).toEqualTypeOf<number>();
  });

  it('should brand nothing useful without the annotation', () => {
    const unannotated = idSchema(z.string());
    // @ts-expect-error -- an unannotated schema's output is not a project id
    const notProject: ProjectId = unannotated.parse('x');
    expectTypeOf(notProject).toEqualTypeOf<ProjectId>();
  });

  it('should type object schemas that compose kinds, keeping their input a string', () => {
    const wire = z.object({ projectId: projectIdSchema, routeId: workingCopyIdSchema.optional() });
    expectTypeOf<z.output<typeof wire>>().toEqualTypeOf<{
      projectId: ProjectId;
      routeId?: WorkingCopyId | undefined;
    }>();
    expectTypeOf<z.input<typeof wire>>().toEqualTypeOf<{ projectId: string; routeId?: string | undefined }>();
  });

  it('should accept only an id type as a kind schema output', () => {
    // @ts-expect-error -- a plain string is not an id kind
    expectTypeOf<IdSchema<string>>().not.toBeNever();
  });
});

describe('the prefix table', () => {
  it('should name each prefix once', () => {
    expectTypeOf<SharedIdPrefix<typeof idPrefix>>().toBeNever();
    expectTypeOf<IdPrefix>().toEqualTypeOf<(typeof idPrefix)[keyof typeof idPrefix]>();
  });

  it('should name a prefix two entries share, and refuse such a table', () => {
    type Shared = { readonly passkey: 'pk'; readonly publicKey: 'pk'; readonly project: 'proj' };
    expectTypeOf<SharedIdPrefix<Shared>>().toEqualTypeOf<'pk'>();
    // @ts-expect-error -- 'pk' does not satisfy the constraint 'never'
    expectTypeOf<UniqueIdPrefix<Shared, SharedIdPrefix<Shared>>>().not.toBeNever();
  });

  it('should keep the prefixes nothing mints out of the table', () => {
    // @ts-expect-error -- `view` is not minted, so it is not a prefix
    prefixedIdFormat({ prefix: 'view', noun: 'view id' });
    // @ts-expect-error -- `publicKey` shared `pk` with `passkey` and is deleted
    expectTypeOf(idPrefix.publicKey).toBeString();
  });
});
