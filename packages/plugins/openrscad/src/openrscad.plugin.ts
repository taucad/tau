import { definePlugin } from '@taucad/runtime/plugin';
import { fieldKernel } from '#field.kernel.js';
import { openrscadKernel } from '#openrscad.kernel.js';

/** Canonical `@taucad/openrscad` plugin factory. @public */
export const openrscad = definePlugin({
  meta: {
    name: '@taucad/openrscad',
  },
  kernels: { default: openrscadKernel, field: fieldKernel },
  presets: { default: ['kernels.default', 'kernels.field'] },
});
