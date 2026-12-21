import { describe, expectTypeOf, it } from 'vitest';
import { catalogKernelOfRuntimeKernel } from '#constants/kernel.constants.js';
import type { CatalogKernelIdOf, KernelId } from '#constants/kernel.constants.js';

describe('catalog id of a runtime kernel', () => {
  it('should resolve literal runtime ids to their own catalog id', () => {
    expectTypeOf(catalogKernelOfRuntimeKernel('openrscad')).toEqualTypeOf<'openscad'>();
    expectTypeOf(catalogKernelOfRuntimeKernel('solidcraft')).toEqualTypeOf<'solidcraft'>();
    expectTypeOf(catalogKernelOfRuntimeKernel('gltf')).toEqualTypeOf<undefined>();
  });

  it('should resolve an unknown id to any catalog id', () => {
    expectTypeOf<CatalogKernelIdOf<string>>().toEqualTypeOf<KernelId | undefined>();
  });
});
