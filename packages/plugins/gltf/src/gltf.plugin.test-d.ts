import { expectTypeOf, test } from 'vitest';
import type { ExpandPluginKernels, ExpandPluginTranscoders } from '@taucad/runtime/plugin';

import { plugin, gltf } from '#index.js';
import type { gltfKernel, gltfTranscoder } from '#index.js';

test('gltf.plugin types', () => {
  const selected = plugin();

  expectTypeOf<ExpandPluginKernels<readonly [typeof selected]>>().toEqualTypeOf<
    readonly [ReturnType<typeof gltfKernel>]
  >();

  expectTypeOf<ExpandPluginTranscoders<readonly [typeof selected]>>().toEqualTypeOf<
    readonly [ReturnType<typeof gltfTranscoder>]
  >();

  expectTypeOf(gltf).toEqualTypeOf(plugin);
});
