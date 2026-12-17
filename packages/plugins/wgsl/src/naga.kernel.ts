import { defineWgslKernel } from '#wgsl.kernel.js';
import { nagaValidator } from '#validator.js';

/**
 * Raw WGSL kernel (blueprint WP-03) validating with naga: a `.wgsl` or `.wesl` file that defines
 * `fn field(p: vec3f) -> f32` becomes a field artifact (`model/vnd.tau.field+json`) that the viewer draws on the GPU.
 * Parameters are `override` declarations with `// @param` lines; textures and a clock are `// @texture` and `// @time`
 * lines (contract v0 section 4). Linking, the contract check and naga run here, with no GPU. Naga (790 KB gzip) loads
 * only when a field model is first opened.
 *
 * @public
 */
export const wgslKernel = defineWgslKernel({
  loadValidator: async () => {
    const module = await import('naga-wasm');
    await module.init();
    return nagaValidator({ parseWgsl: module.parseWgsl, validate: module.validate });
  },
  // The mesher's WebGL2 fallback (blueprint WP-13) translates through naga, so it is wired here and nowhere else.
  loadWebGl2Sampler: async () => {
    const [naga, { webGl2MeshSampler }] = await Promise.all([import('naga-wasm'), import('#mesh-webgl2.js')]);
    await naga.init();
    return webGl2MeshSampler(naga);
  },
});
