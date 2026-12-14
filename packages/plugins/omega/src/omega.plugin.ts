import { definePlugin } from '@taucad/runtime/plugin';

import { omegaKernel } from '#omega.kernel.js';

/** Canonical `@taucad/omega` plugin factory. @public */
export const omega = definePlugin({
  meta: {
    name: '@taucad/omega',
  },

  kernels: {
    default: omegaKernel,
  },

  presets: {
    default: ['kernels.default'],
  },
});
