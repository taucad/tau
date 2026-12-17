/* oxlint-disable no-barrel-files/no-barrel-files -- public package entry */
export { wgsl, wgsl as plugin } from '#wgsl.plugin.js';

export { wgslKernel } from '#naga.kernel.js';
export { createWgslKernel } from '#wgsl.kernel.js';
export type { CreateWgslKernelOptions } from '#wgsl.kernel.js';
export type { WgslFieldSamplerOpener, WgslMeshJob, WgslMeshSampler } from '#mesh-sampler.js';
export { createWebGpuShaderCompiler } from '#webgpu.js';
export type { WgslCompilationMessage, WgslGpu, WgslGpuDevice, WgslShaderCompiler } from '#webgpu.js';
