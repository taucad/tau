/**
 * The E1b contract reaches the revision layer: `RevisionFileSystem` is `RootedFileSystem` without `watch`, so the
 * trust members a rooted view may offer are on it, each optional, with no edit to `revision-effects.types.ts`.
 */

import { expectTypeOf, test } from 'vitest';

import type { CheckoutId, TreeId } from '@taucad/project-core/checkout-id';
import type { RevisionId } from '@taucad/project-core/revision-id';

import type { RevisionFileSystem } from '#revision-effects.types.js';

test('RevisionFileSystem exposes the optional trust members', () => {
  expectTypeOf<RevisionFileSystem>().toHaveProperty('trustedEntries');
  expectTypeOf<RevisionFileSystem>().toHaveProperty('measure');
  expectTypeOf<RevisionFileSystem>().toHaveProperty('answered');
  expectTypeOf<RevisionFileSystem>().toHaveProperty('keepAnswered');
  expectTypeOf<RevisionFileSystem>().toHaveProperty('flagged');

  expectTypeOf<undefined>().toExtend<RevisionFileSystem['trustedEntries']>();
  expectTypeOf<undefined>().toExtend<RevisionFileSystem['measure']>();
  expectTypeOf<undefined>().toExtend<RevisionFileSystem['answered']>();
  expectTypeOf<undefined>().toExtend<RevisionFileSystem['keepAnswered']>();
  expectTypeOf<undefined>().toExtend<RevisionFileSystem['flagged']>();

  type Answered = Awaited<ReturnType<NonNullable<RevisionFileSystem['answered']>>>;
  expectTypeOf<undefined>().toExtend<Answered>();
  expectTypeOf<NonNullable<Answered>>().toHaveProperty('treeId').toEqualTypeOf<TreeId>();
  expectTypeOf<NonNullable<Answered>>().toHaveProperty('checkoutId').toEqualTypeOf<CheckoutId>();
  expectTypeOf<Parameters<NonNullable<RevisionFileSystem['answered']>>[0]>().toEqualTypeOf<CheckoutId>();
  expectTypeOf<string>().not.toExtend<CheckoutId>();
  expectTypeOf<NonNullable<Answered>['head']>().toEqualTypeOf<RevisionId | undefined>();
  expectTypeOf<NonNullable<Answered>>().toHaveProperty('epoch').toEqualTypeOf<number>();
  expectTypeOf<Parameters<NonNullable<RevisionFileSystem['keepAnswered']>>[0]>().toEqualTypeOf<NonNullable<Answered>>();
  expectTypeOf<ReturnType<NonNullable<RevisionFileSystem['keepAnswered']>>>().toEqualTypeOf<Promise<boolean>>();

  type Answer = Awaited<ReturnType<NonNullable<RevisionFileSystem['trustedEntries']>>>;
  expectTypeOf<Answer['trusted'][number]['ids']>().toHaveProperty('blobOid');
  expectTypeOf<Answer['trusted'][number]['ids']>().toHaveProperty('sha256');
  expectTypeOf<Parameters<NonNullable<RevisionFileSystem['measure']>>[0]>().toEqualTypeOf<readonly string[]>();

  type Measured = Awaited<ReturnType<NonNullable<RevisionFileSystem['measure']>>>[number];
  expectTypeOf<Extract<Measured, { stat: Readonly<{ size: number; mtimeMs: number }> }>['ids']>().toEqualTypeOf<
    Readonly<Required<{ blobOid: string; sha256: string }>>
  >();
  expectTypeOf<{ blobOid?: string; sha256?: string }>().not.toExtend<Answer['trusted'][number]['ids']>();
});
