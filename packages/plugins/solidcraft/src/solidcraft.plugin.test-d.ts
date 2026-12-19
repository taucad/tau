import { expectTypeOf, test } from 'vitest';
import type { ExpandPluginKernels } from '@taucad/runtime/plugin';

import { plugin, solidcraft } from '#index.js';
import type { solidcraftKernel } from '#index.js';

test('solidcraft.plugin types', () => {
  const selected = plugin();

  expectTypeOf<ExpandPluginKernels<readonly [typeof selected]>>().toEqualTypeOf<
    readonly [ReturnType<typeof solidcraftKernel>]
  >();

  expectTypeOf(solidcraft).toEqualTypeOf(plugin);
});
