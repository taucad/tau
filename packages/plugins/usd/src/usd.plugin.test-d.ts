import { expectTypeOf, test } from 'vitest';
import type { ExpandPluginKernels } from '@taucad/runtime/plugin';

import { plugin, usd } from '#index.js';
import type { usdKernel } from '#index.js';

test('usd.plugin types', () => {
  const selected = plugin();

  expectTypeOf<ExpandPluginKernels<readonly [typeof selected]>>().toEqualTypeOf<
    readonly [ReturnType<typeof usdKernel>]
  >();

  expectTypeOf(usd).toEqualTypeOf(plugin);
});
