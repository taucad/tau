import { expectTypeOf, test } from 'vitest';
import type { ExpandPluginTranscoders } from '@taucad/runtime/plugin';

import { plugin, image } from '#index.js';
import type { fieldTranscoder, rasterTranscoder, renderTranscoder, svgTranscoder } from '#index.js';

test('image.plugin types', () => {
  const selected = plugin();

  expectTypeOf<ExpandPluginTranscoders<readonly [typeof selected]>>().toEqualTypeOf<
    readonly [
      ReturnType<typeof renderTranscoder>,
      ReturnType<typeof fieldTranscoder>,
      ReturnType<typeof svgTranscoder>,
      ReturnType<typeof rasterTranscoder>,
    ]
  >();

  expectTypeOf(image).toEqualTypeOf(plugin);
});
