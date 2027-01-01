import { definePlugin } from '@taucad/runtime/plugin';

import { usdKernel } from '#usd.kernel.js';

/** Canonical `@taucad/usd` plugin factory. @public */
export const usd = definePlugin({
  meta: {
    name: '@taucad/usd',
  },

  kernels: {
    default: usdKernel,
  },

  presets: {
    default: ['kernels.default'],
  },
});
