import { describe, expectTypeOf, it } from 'vitest';
import type { RevisionId } from '@taucad/project-core/revision-id';
import type { z } from 'zod';
import type { revisionMetadataSchema } from '#algorithms/revision-metadata.js';

describe('revision substrate opaque identity', () => {
  it('does not admit plain strings where authority identities are required', () => {
    expectTypeOf<RevisionId>().toExtend<string>();

    // @ts-expect-error plain strings require runtime validation before they become revision identities
    const revision: RevisionId = 'rev-unvalidated';
    expectTypeOf(revision).toEqualTypeOf<RevisionId>();
  });

  it('keeps the id of a revision record a kind, beside the actor id that is text', () => {
    expectTypeOf<z.output<typeof revisionMetadataSchema>['id']>().toEqualTypeOf<RevisionId>();
  });
});
