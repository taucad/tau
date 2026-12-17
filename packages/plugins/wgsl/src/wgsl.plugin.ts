import { definePlugin } from '@taucad/runtime/plugin';

import { wgslKernel } from '#naga.kernel.js';

/** Canonical `@taucad/wgsl` plugin factory. @public */
export const wgsl = definePlugin({
  meta: {
    name: '@taucad/wgsl',
  },

  kernels: {
    default: wgslKernel,
  },

  presets: {
    default: ['kernels.default'],
  },
});
