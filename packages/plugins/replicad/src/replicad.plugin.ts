import { definePlugin } from '@taucad/runtime/plugin';
import { replicadKernel } from '#replicad.kernel.js';
import { solidcraftKernel } from '#solidcraft.kernel.js';

/** Canonical `@taucad/replicad` plugin factory. @public */
export const replicad = definePlugin({
  meta: {
    name: '@taucad/replicad',
  },

  kernels: {
    default: replicadKernel,
    solidcraft: solidcraftKernel,
  },

  presets: {
    default: ['kernels.default'],
    // SolidCraft Code (beta) beside Replicad: TSX parts that import `solidcraft`.
    withSolidcraft: ['kernels.default', 'kernels.solidcraft'],
  },
});
