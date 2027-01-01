import { definePlugin } from '@taucad/runtime/plugin';

import { solidcraftKernel } from '#solidcraft.kernel.js';

/** Canonical `@taucad/solidcraft` plugin factory. @public */
export const solidcraft = definePlugin({
  meta: {
    name: '@taucad/solidcraft',
  },

  kernels: {
    default: solidcraftKernel,
  },

  presets: {
    default: ['kernels.default'],
  },
});
