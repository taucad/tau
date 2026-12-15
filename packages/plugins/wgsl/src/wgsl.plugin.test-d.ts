import { expectTypeOf, test } from 'vitest';
import type { ExpandPluginKernels } from '@taucad/runtime/plugin';

import { plugin, wgsl } from '#index.js';
import type { wgslKernel } from '#index.js';

test('wgsl.plugin types', () => {
  const selected = plugin();

  expectTypeOf<ExpandPluginKernels<readonly [typeof selected]>>().toEqualTypeOf<
    readonly [ReturnType<typeof wgslKernel>]
  >();

  expectTypeOf(wgsl).toEqualTypeOf(plugin);
});
