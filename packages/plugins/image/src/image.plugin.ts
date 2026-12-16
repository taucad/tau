import { definePlugin } from '@taucad/runtime/plugin';
import { fieldTranscoder, renderTranscoder } from '#image.transcoder.js';
import { rasterTranscoder } from '#raster/raster.transcoder.js';
import { svgTranscoder } from '#svg.transcoder.js';

/** Canonical `@taucad/image` plugin factory. @public */
export const image = definePlugin({
  meta: {
    name: '@taucad/image',
  },

  transcoders: {
    render: renderTranscoder,
    field: fieldTranscoder,
    svg: svgTranscoder,
    raster: rasterTranscoder,
  },

  presets: {
    default: ['transcoders.render', 'transcoders.field', 'transcoders.svg', 'transcoders.raster'],
  },
});
