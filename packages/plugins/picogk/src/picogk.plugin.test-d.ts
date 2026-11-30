import { expectTypeOf, test } from 'vitest';
import type { ExpandPluginKernels } from '@taucad/runtime/plugin';

import { plugin, picogk } from '#index.js';

import type { picogkKernel } from '#index.js';

test('picogk.plugin types', () => {
  const selected = plugin({
    kernels: {
      default: {
        closure: {
          workerExecutable: '/worker',
          workerSha256: 'a'.repeat(64),
          resourceFiles: [{ path: '/resource', sha256: 'b'.repeat(64), label: 'resource' }],
        },
      },
    },
  });

  expectTypeOf<ExpandPluginKernels<readonly [typeof selected]>>().toEqualTypeOf<
    readonly [ReturnType<typeof picogkKernel>]
  >();

  expectTypeOf(picogk).toEqualTypeOf(plugin);
});
