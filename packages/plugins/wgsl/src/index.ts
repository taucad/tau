/* oxlint-disable no-barrel-files/no-barrel-files -- public package entry */
export { wgsl, wgsl as plugin } from '#wgsl.plugin.js';

export { createWgslKernel, wgslKernel } from '#wgsl.kernel.js';
export type { CreateWgslKernelOptions } from '#wgsl.kernel.js';
export { createWebGpuShaderCompiler } from '#validator.js';
export type { WgslCompilationMessage, WgslGpu, WgslGpuDevice, WgslShaderCompiler } from '#validator.js';
