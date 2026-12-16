import type { FieldNaga, FieldNagaObject, FieldWebGl2Target } from '@taucad/field-core/webgl2';
import { createFieldWebGl2Sampler } from '@taucad/field-core/webgl2';

import type { WgslWebGl2SamplerOpener } from '#mesh-sampler.js';

/**
 * The WebGL2 mesh route (blueprint WP-13): naga translates the field to GLSL ES 3.00 and a fragment entry samples it
 * in z-slices. Takes naga initialised rather than importing it, so naga-wasm stays in `#naga.kernel.js` alone.
 *
 * @param naga - The naga-wasm functions, after `init()`.
 * @param target - WebGL2 context source; a new `OffscreenCanvas` by default.
 * @returns The opener `createWgslMeshSampler` falls back to.
 */
export const webGl2MeshSampler =
  <Module extends FieldNagaObject, Info extends FieldNagaObject>(
    naga: FieldNaga<Module, Info>,
    target?: FieldWebGl2Target,
  ): WgslWebGl2SamplerOpener =>
  async (program, job) =>
    createFieldWebGl2Sampler(program, { ...job, naga, ...(target ? { target } : {}) });
