import { expectTypeOf, test } from 'vitest';
import type { ExpandPluginKernels } from '@taucad/runtime/plugin';

import { plugin, omega, omegaNative } from '#index.js';
import type { omegaKernel } from '#index.js';

test('omega.plugin types', () => {
  // A closure holding exactly the launch set, which the deployment maps to the options of an explicit `closure`.
  const closureOptions = omegaNative.optionsFromClosure({
    package: '@taucad/omega',
    dependency: 'engine',
    root: '/store/closures/sha256/fixture',
    closureIntegrity: 'sha256-AAAA',
    files: omegaNative.launchSet([]).map((path) => ({ path, byteLength: 1, sha256: '0'.repeat(64), mode: 0o644 })),
  });

  const selected = plugin({ kernels: { default: { closure: closureOptions } } });

  expectTypeOf<ExpandPluginKernels<readonly [typeof selected]>>().toEqualTypeOf<
    readonly [ReturnType<typeof omegaKernel>]
  >();

  expectTypeOf(omega).toEqualTypeOf(plugin);
});
